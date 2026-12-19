import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asHeader,
  authorize,
  bodyCid,
  Cid,
  decode,
  encode,
  fromHex,
  type LiveEvent,
  liveEvents,
  liveUrl,
  recordCid,
  secretKeySigner,
  signRecord,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createHandler, deliver, LIVE_RING_LIMIT, LiveBus, listen, Storage, staticKeys } from "../src/index.ts";

const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";

let root: string;
let storage: Storage;
let bus: LiveBus;
let server: Server;
let base: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "pol-live-"));
  storage = new Storage(root);
  bus = new LiveBus();
  server = await listen(createHandler({ storage, keys: staticKeys({ [ALICE]: [alice.pub] }), live: bus, liveHeartbeatMs: 50 }), 0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  storage.close();
  rmSync(root, { recursive: true, force: true });
});

async function deliverEvent(type: string, key: string, to?: string, body: ValueMap = { n: key }) {
  const header = await signRecord({ by: ALICE, ...(to ? { to } : {}), type, key, at: Date.now(), body: bodyCid(body) }, alice);
  const res = await fetch(`${base}/.well-known/zu-recs`, {
    method: "POST",
    body: encode({ recs: [header], blocks: { [bodyCid(body).toString()]: body } }).slice(),
  });
  expect(res.status).toBe(200);
  return recordCid(header).toString();
}

async function waitFor(cond: () => boolean) {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
}

test("a matching record that reaches the host is announced; others are not", async () => {
  const controller = new AbortController();
  const seen: LiveEvent[] = [];
  const reading = (async () => {
    try {
      for await (const e of liveEvents(liveUrl(base, { to: CITY, type: "ev/*" }), controller.signal)) seen.push(e);
    } catch {}
  })();
  await waitFor(() => bus.size === 1);
  await deliverEvent("ev/note", "elsewhere");
  const cid = await deliverEvent("ev/event", "k1", CITY);
  await waitFor(() => seen.length > 0);
  expect(seen).toEqual([{ cid, by: ALICE, to: CITY, type: "ev/event" }]);
  controller.abort();
  await reading;
  await waitFor(() => bus.size === 0);
  expect(bus.size).toBe(0);
});

test("the stream is server-sent events with comments while idle, and CORS open", async () => {
  const controller = new AbortController();
  const res = await fetch(`${base}/.well-known/zu-live?by=${ALICE}`, { signal: controller.signal });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/event-stream");
  expect(res.headers.get("access-control-allow-origin")).toBe("*");
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const text = new TextDecoder();
  let got = "";
  while (!got.includes(":\n\n:\n\n")) got += text.decode((await reader.read()).value);
  controller.abort();
});

test("a filter the host declines is 400", async () => {
  expect((await fetch(`${base}/.well-known/zu-live`)).status).toBe(400);
  expect((await fetch(`${base}/.well-known/zu-live?type=Ev/x`)).status).toBe(400);
  expect((await fetch(`${base}/.well-known/zu-live?by=${ALICE}&n=3`)).status).toBe(400);
});

async function read(filter: { to?: string; by?: string }, carry: boolean, count: number, act: () => Promise<void>): Promise<LiveEvent[]> {
  const controller = new AbortController();
  const seen: LiveEvent[] = [];
  const before = bus.size;
  const reading = (async () => {
    try {
      for await (const e of liveEvents(liveUrl(base, filter), controller.signal, fetch, { carry })) seen.push(e);
    } catch {}
  })();
  await waitFor(() => bus.size === before + 1);
  await act();
  await waitFor(() => seen.length >= count);
  controller.abort();
  await reading;
  return seen;
}

test("asked to, an event carries the record: its header as the host holds it, and its body when it is small", async () => {
  let small = "";
  let large = "";
  const seen = await read({ to: CITY }, true, 2, async () => {
    small = await deliverEvent("ev/event", "small", CITY);
    large = await deliverEvent("ev/event", "large", CITY, { n: "x".repeat(5_000) });
  });
  expect(seen.map((e) => e.cid)).toEqual([small, large]);
  for (const e of seen) {
    expect(Cid.parse(e.cid).matches(e.rec as Uint8Array)).toBe(true);
    const header = asHeader(decode(e.rec as Uint8Array));
    expect(typeof header !== "string" && recordCid(header).toString()).toBe(e.cid);
  }
  const [first, second] = seen as [LiveEvent, LiveEvent];
  expect(decode(first.block as Uint8Array)).toEqual({ n: "small" });
  expect(encode(decode(first.block as Uint8Array))).toEqual(first.block);
  expect(second.block).toBeUndefined();
  expect(second).toMatchObject({ by: ALICE, to: CITY, type: "ev/event" });
});

test("not asked to, the host sends the events sync.md describes, the record's CID, by, to and type", async () => {
  let cid = "";
  const seen = await read({ to: CITY }, false, 1, async () => {
    cid = await deliverEvent("ev/event", "k1", CITY);
  });
  expect(seen).toEqual([{ cid, by: ALICE, to: CITY, type: "ev/event" }]);
});

test("a host that announces a record it does not hold carries nothing of it", async () => {
  const body = { n: "ghost" };
  const header = await signRecord({ by: ALICE, to: CITY, type: "ev/event", key: "ghost", at: Date.now(), body: bodyCid(body) }, alice);
  const seen = await read({ to: CITY }, true, 1, async () => {
    bus.publish(recordCid(header), header);
  });
  expect(seen).toEqual([{ cid: recordCid(header).toString(), by: ALICE, to: CITY, type: "ev/event" }]);
});

async function readRawFrames(url: string, headers: HeadersInit = {}, untilText = ":\n\n"): Promise<string> {
  const controller = new AbortController();
  const res = await fetch(url, { headers, signal: controller.signal });
  expect(res.status).toBe(200);
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let out = "";
  try {
    while (!out.includes(untilText)) {
      const step = await reader.read();
      if (step.done) break;
      out += decoder.decode(step.value);
    }
  } finally {
    controller.abort();
    reader.releaseLock();
  }
  return out;
}

test("zu-live emits epoch:seq cursors, replays missed active and matured held-back records, and signals caught_up or reset", async () => {
  const readyText = await readRawFrames(`${base}/.well-known/zu-live?to=${CITY}`, {}, `ready\n\n:\n\n`);
  expect(readyText).toContain(`: pol-live ${bus.epoch}:0 ready\n\n`);

  const activeCid = await deliverEvent("ev/event", "a1", CITY);

  const futureAt = Date.now() + 86_400_000;
  const heldBody: ValueMap = { n: "held-back" };
  const heldHeader = await signRecord({ by: ALICE, to: CITY, type: "ev/event", key: "hb1", at: futureAt, body: bodyCid(heldBody) }, alice);
  const heldCid = recordCid(heldHeader).toString();
  await deliver(
    { storage, keys: staticKeys({ [ALICE]: [alice.pub] }), live: bus },
    decode(encode({ recs: [heldHeader], blocks: { [bodyCid(heldBody).toString()]: heldBody } })),
  );
  await new Promise((r) => setTimeout(r, 15));
  expect(bus.currentSeq).toBe(1);

  storage.releaseHeldBack(futureAt + 1_000);
  await waitFor(() => bus.currentSeq === 2);

  const replayText = await readRawFrames(
    `${base}/.well-known/zu-live?to=${CITY}&after=${encodeURIComponent(`${bus.epoch}:0`)}`,
    {},
    `caught_up\n\n:\n\n`,
  );
  expect(replayText).toContain(`id: ${bus.epoch}:1\ndata: `);
  expect(replayText).toContain(activeCid);
  expect(replayText).toContain(`id: ${bus.epoch}:2\ndata: `);
  expect(replayText).toContain(heldCid);
  expect(replayText).toContain(`: pol-live ${bus.epoch}:2 caught_up\n\n`);
  expect(replayText.indexOf(`id: ${bus.epoch}:1`)).toBeLessThan(replayText.indexOf(`id: ${bus.epoch}:2`));
  expect(replayText.indexOf(`id: ${bus.epoch}:2`)).toBeLessThan(replayText.indexOf(`: pol-live ${bus.epoch}:2 caught_up`));

  const caughtUpViaHeader = await readRawFrames(
    `${base}/.well-known/zu-live?to=${CITY}`,
    { "last-event-id": `${bus.epoch}:2` },
    `caught_up\n\n:\n\n`,
  );
  expect(caughtUpViaHeader).not.toContain("data: ");
  expect(caughtUpViaHeader).toContain(`: pol-live ${bus.epoch}:2 caught_up\n\n`);

  const wrongEpochText = await readRawFrames(`${base}/.well-known/zu-live?to=${CITY}&after=0000000000000000:1`, {}, `reset\n\n:\n\n`);
  expect(wrongEpochText).not.toContain("data: ");
  expect(wrongEpochText).toContain(`: pol-live ${bus.epoch}:2 reset\n\n`);

  expect((await fetch(`${base}/.well-known/zu-live?to=${CITY}&after=not-a-cursor`)).status).toBe(400);
});

test("zu-live ring buffer evicts past LIVE_RING_LIMIT and gates private me/* replay strictly in order", async () => {
  const privBody: ValueMap = { secret: 1 };
  const privHeader = await signRecord({ by: ALICE, type: "me/box", key: "s1", at: Date.now(), body: bodyCid(privBody) }, alice);
  const privCid = recordCid(privHeader).toString();
  await deliver(
    { storage, keys: staticKeys({ [ALICE]: [alice.pub] }), live: bus },
    decode(encode({ recs: [privHeader], blocks: { [bodyCid(privBody).toString()]: privBody } })),
  );
  const pubCid = await deliverEvent("ev/event", "p1", CITY);
  await waitFor(() => bus.currentSeq === 2);

  const unauthReplay = await readRawFrames(
    `${base}/.well-known/zu-live?by=${ALICE}&after=${encodeURIComponent(`${bus.epoch}:0`)}`,
    {},
    `caught_up\n\n:\n\n`,
  );
  expect(unauthReplay).not.toContain(privCid);
  expect(unauthReplay).toContain(pubCid);

  const authUrl = `${base}/.well-known/zu-live?by=${ALICE}&after=${encodeURIComponent(`${bus.epoch}:0`)}`;
  const authHeader = await authorize(ALICE, authUrl, alice);
  const authReplay = await readRawFrames(authUrl, { authorization: authHeader }, `caught_up\n\n:\n\n`);
  expect(authReplay).toContain(privCid);
  expect(authReplay).toContain(pubCid);
  expect(authReplay.indexOf(privCid)).toBeLessThan(authReplay.indexOf(pubCid));
  expect(authReplay.indexOf(pubCid)).toBeLessThan(authReplay.indexOf("caught_up"));

  for (let i = 0; i < LIVE_RING_LIMIT + 5; i++) {
    bus.publish(recordCid(privHeader), privHeader);
  }
  await waitFor(() => bus.currentSeq >= LIVE_RING_LIMIT + 7);
  const overflowText = await readRawFrames(
    `${base}/.well-known/zu-live?to=${CITY}&after=${encodeURIComponent(`${bus.epoch}:0`)}`,
    {},
    `reset\n\n:\n\n`,
  );
  expect(overflowText).toContain(`: pol-live ${bus.epoch}:${bus.currentSeq} reset\n\n`);
});
