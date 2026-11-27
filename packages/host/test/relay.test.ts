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
import { answerRelay, clientOf, createHandler, listen, Relay, Storage, staticKeys } from "../src/index.ts";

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
  // Empty rooms make way for new ones: a full table does not keep a login out.
  for (const r of ["a", "b", "c"]) await fetch(`${origin}/.well-known/zu-relay/${r.repeat(32)}`);
  expect((await fetch(`${origin}/.well-known/zu-relay/${"d".repeat(32)}`, { method: "POST", body: new Uint8Array(1) })).status).toBe(204);
  // Messages nobody has read are never pushed out: with all three rooms holding one, a fourth is refused for now.
  for (const r of ["e", "f"]) await fetch(`${origin}/.well-known/zu-relay/${r.repeat(32)}`, { method: "POST", body: new Uint8Array(1) });
  expect((await fetch(`${origin}/.well-known/zu-relay/${"0".repeat(32)}`, { method: "POST", body: new Uint8Array(1) })).status).toBe(503);
  // Asking about a room then is answered as for an empty one; the waiting messages are all still there.
  expect((await fetch(`${origin}/.well-known/zu-relay/${"1".repeat(32)}`)).status).toBe(404);
  for (const r of ["d", "e", "f"]) expect((await fetch(`${origin}/.well-known/zu-relay/${r.repeat(32)}`)).status).toBe(200);
  // Read, they make way.
  expect((await fetch(`${origin}/.well-known/zu-relay/${"0".repeat(32)}`, { method: "POST", body: new Uint8Array(1) })).status).toBe(204);
  expect((await fetch(`${origin}/.well-known/zu-relay/not-a-room`)).status).toBe(404);
});

const ROOM = (n: number): string => n.toString(16).padStart(32, "0");

test("empty rooms make way first, then read ones; an unread message is never pushed out", () => {
  let t = 0;
  const r = new Relay({ now: () => t, maxRooms: 3 });
  for (const n of [1, 2, 3]) expect(r.get(ROOM(n))).toBeUndefined();
  expect(r.put(ROOM(4), Uint8Array.of(4))).toBe("put"); // room 1 made way
  expect(r.size).toBe(3);
  expect(r.put(ROOM(5), Uint8Array.of(5))).toBe("put"); // room 2
  expect(r.put(ROOM(6), Uint8Array.of(6))).toBe("put"); // room 3
  expect(r.put(ROOM(7), Uint8Array.of(7))).toBe("full");
  expect(r.get(ROOM(8))).toBeUndefined();
  expect(r.size).toBe(3);
  expect(r.get(ROOM(4))).toEqual(Uint8Array.of(4));
  expect(r.put(ROOM(7), Uint8Array.of(7))).toBe("put"); // room 4, read, made way
  expect(r.get(ROOM(4))).toBeUndefined();
  // A room keeps its one message for 5 minutes from when it opened, read or not.
  expect(r.put(ROOM(5), Uint8Array.of(9))).toBe("taken");
  t += 5 * 60_000;
  expect(r.get(ROOM(5))).toBeUndefined();
  expect(r.size).toBe(1);
  expect(r.bytes).toBe(0);
});

test("one client may have only so many unread messages waiting, and all of them only so many bytes", () => {
  const r = new Relay({ perClient: 2, maxBytes: 100 });
  expect(r.put(ROOM(1), new Uint8Array(10), "1.2.3.4")).toBe("put");
  expect(r.put(ROOM(2), new Uint8Array(10), "1.2.3.4")).toBe("put");
  expect(r.put(ROOM(3), new Uint8Array(10), "1.2.3.4")).toBe("yours");
  expect(r.put(ROOM(3), new Uint8Array(10), "5.6.7.8")).toBe("put");
  r.get(ROOM(1));
  expect(r.put(ROOM(4), new Uint8Array(10), "1.2.3.4")).toBe("put");
  // 40 bytes held; 70 more do not fit until a read message makes way.
  expect(r.put(ROOM(5), new Uint8Array(70), "9.9.9.9")).toBe("put"); // room 1 (read) made way
  expect(r.bytes).toBe(100);
  expect(r.put(ROOM(6), new Uint8Array(1), "9.9.9.9")).toBe("full");
});

test("each request looks only at what it needs: 10,000 rooms cost as little as 10", () => {
  let t = 0;
  const r = new Relay({ now: () => t });
  for (let n = 0; n < 10_000; n++) r.put(ROOM(n), Uint8Array.of(1), `10.${n % 250}.0.1`);
  const started = performance.now();
  for (let n = 0; n < 50_000; n++) r.get(ROOM(n % 10_000));
  expect(performance.now() - started).toBeLessThan(500);
  t += 5 * 60_000;
  r.get(ROOM(0));
  expect(r.size).toBe(1);
});

test("the relay's client is the address that connected, or behind a proxy the last one it names that is not its own", () => {
  expect(clientOf("203.0.113.7", "1.1.1.1")).toBe("203.0.113.7");
  expect(clientOf("127.0.0.1", "198.51.7.9")).toBe("198.51.7.9");
  // What the client wrote itself is further left and not read; the proxies' own addresses are passed over.
  expect(clientOf("127.0.0.1", "6.6.6.6, 198.51.7.9, 10.0.0.2")).toBe("198.51.7.9");
  expect(clientOf("::ffff:127.0.0.1", "100.64.1.1, 198.51.7.9, 100.70.0.3")).toBe("198.51.7.9");
  // An IPv6 network counts as one client by its /64.
  expect(clientOf("2001:db8:1:2:aaaa::1", null)).toBe(clientOf("2001:db8:1:2:bbbb::9", null));
  expect(clientOf("2001:db8:1:2::1", null)).not.toBe(clientOf("2001:db8:1:3::1", null));
  expect(clientOf("::1", null)).toBe("inside");
  expect(clientOf("127.0.0.1", "not an address")).toBe("");
});

test("over HTTP, the limit per client is told apart by who connected", async () => {
  const r = new Relay({ perClient: 1 });
  const post = (n: number, direct: string, forwarded?: string) =>
    answerRelay(
      new Request(`http://h/.well-known/zu-relay/${ROOM(n)}`, {
        method: "POST",
        body: Uint8Array.of(1),
        headers: forwarded ? { "x-forwarded-for": forwarded } : {},
      }),
      ROOM(n),
      r,
      direct,
    );
  expect((await post(1, "127.0.0.1", "198.51.7.9")).status).toBe(204);
  expect((await post(2, "127.0.0.1", "198.51.7.9")).status).toBe(503);
  expect((await post(2, "127.0.0.1", "198.51.7.10")).status).toBe(204);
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
