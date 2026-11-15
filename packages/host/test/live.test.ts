import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bodyCid, encode, fromHex, type LiveEvent, liveEvents, liveUrl, recordCid, secretKeySigner, signRecord } from "@pol/zu";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createHandler, LiveBus, listen, Storage, staticKeys } from "../src/index.ts";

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

async function deliverEvent(type: string, key: string, to?: string) {
  const body = { n: key };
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
    } catch {
      // aborted
    }
  })();
  await waitFor(() => bus.size === 1);
  await deliverEvent("ev/note", "elsewhere"); // no city: does not match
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
