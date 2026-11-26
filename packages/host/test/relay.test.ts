import { mkdtempSync, rmSync } from "node:fs";
import { get, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  keyBelongs,
  keyMessage,
  newLoginCode,
  postSealed,
  publicKeyOf,
  randomSecretKey,
  readKeyMessage,
  sealKey,
  toMultikey,
  unsealKey,
  waitForSealed,
} from "@pol/zu";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createHandler, listen, Relay, Storage, staticKeys } from "../src/index.ts";

const DID = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
let root: string;
let storage: Storage;
let server: Server;
let origin: string;
let now = 0;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "pol-relay-"));
  storage = new Storage(root);
  now = Date.now();
  const relay = new Relay({ now: () => now, maxRooms: 3 });
  server = await listen(createHandler({ storage, keys: staticKeys({}), relay, loginPage: "https://pol.4seas.example/login" }), 0);
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  storage.close();
  rmSync(root, { recursive: true, force: true });
});

test("a key handed between devices through the relay, which cannot read it", async () => {
  const sk = randomSecretKey();
  const code = await newLoginCode(origin); // the receiving page shows this
  const { roomUrl, sealed } = await sealKey(code.url, keyMessage(DID, sk)); // the login page, on the other device
  const empty = await fetch(roomUrl);
  expect(empty.status).toBe(404); // nothing yet
  expect(empty.headers.get("cache-control")).toBe("no-store");
  await postSealed(roomUrl, sealed);
  await expect(postSealed(roomUrl, sealed)).rejects.toThrow(/used already/); // one message per room: 409
  const got = await waitForSealed(code.roomUrl, { intervalMs: 10, timeoutMs: 1000 });
  const msg = readKeyMessage((await unsealKey(code, got as Uint8Array)) as Uint8Array, DID);
  expect(msg?.key).toEqual(sk);
  expect(await keyBelongs(msg as NonNullable<typeof msg>, (_d, pub) => pub === toMultikey(publicKeyOf(sk)))).toBe(true);
});

test("rooms are forgotten after 5 minutes, hold at most 64 KiB, and the host limits how many it holds", async () => {
  const room = `${origin}/.well-known/zu-relay/00112233445566778899aabbccddeeff`;
  expect((await fetch(room, { method: "POST", body: new Uint8Array(65 * 1024) })).status).toBe(413);
  expect((await fetch(room, { method: "POST", body: new Uint8Array(10) })).status).toBe(204);
  const got = await fetch(room);
  expect(got.status).toBe(200);
  expect(got.headers.get("access-control-allow-origin")).toBe("*");
  now += 5 * 60_000;
  expect((await fetch(room)).status).toBe(404);
  for (const r of ["a", "b", "c"]) await fetch(`${origin}/.well-known/zu-relay/${r.repeat(32)}`);
  expect((await fetch(`${origin}/.well-known/zu-relay/${"d".repeat(32)}`, { method: "POST", body: new Uint8Array(1) })).status).toBe(503);
  expect((await fetch(`${origin}/.well-known/zu-relay/not-a-room`)).status).toBe(404);
});

test("a browser opening a room's address, as a phone's camera does with the QR code, is sent to the page that reads it", async () => {
  const id = "00112233445566778899aabbccddeeff";
  const room = `${origin}/.well-known/zu-relay/${id}`;
  // Node's fetch sends Sec-Fetch-Mode: cors whatever it is given, so a browser's navigation is sent with node:http.
  const browse = (url: string, headers: Record<string, string>): Promise<{ status: number; location: string | undefined }> =>
    new Promise((resolve, reject) => {
      get(url, { headers }, (res) => {
        res.resume();
        resolve({ status: res.statusCode ?? 0, location: res.headers.location });
      }).on("error", reject);
    });
  expect(await browse(room, { "sec-fetch-mode": "navigate", accept: "text/html" })).toEqual({ status: 302, location: `/link?room=${id}` });
  // An older browser that sends no Sec-Fetch headers is known by asking for a page.
  expect((await browse(room, { accept: "text/html,application/xhtml+xml" })).location).toBe(`/link?room=${id}`);
  // The pages' own requests are fetches: the room answers them as before, and the visit opened nothing in it.
  expect((await browse(room, { "sec-fetch-mode": "cors", accept: "*/*" })).status).toBe(404);
  expect((await fetch(room)).status).toBe(404);
  expect((await fetch(room, { method: "POST", body: new Uint8Array(3) })).status).toBe(204);
  expect((await fetch(room)).status).toBe(200);
  expect((await browse(`${origin}/.well-known/zu-relay/not-a-room`, { "sec-fetch-mode": "navigate" })).status).toBe(404);
});

test("zu-login names the login page, as plain text", async () => {
  const res = await fetch(`${origin}/.well-known/zu-login`);
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("https://pol.4seas.example/login");
});
