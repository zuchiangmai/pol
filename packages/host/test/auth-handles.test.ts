import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authorize, fromHex, NonceStore, secretKeySigner } from "@pol/zu";
import { afterEach, beforeEach, expect, test } from "vitest";
import { askingDid, createHandler, HandleTable, requireDid, Storage, staticKeys, Unauthorized } from "../src/index.ts";

const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

let root: string;
let storage: Storage;
let handles: HandleTable;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pol-auth-"));
  storage = new Storage(root);
  handles = new HandleTable(root);
});

afterEach(() => {
  handles.close();
  storage.close();
  rmSync(root, { recursive: true, force: true });
});

test("zu-did answers the DID of the handle the request was sent to, as plain text, CORS open", async () => {
  handles.set("Alice.Pol.test", ALICE);
  const handler = createHandler({ storage, keys: staticKeys({}), handles });
  const res = await handler(new Request("http://alice.pol.test/.well-known/zu-did"));
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/plain");
  expect(res.headers.get("access-control-allow-origin")).toBe("*");
  expect(await res.text()).toBe(ALICE);
  expect((await handler(new Request("http://bob.pol.test/.well-known/zu-did"))).status).toBe(404);
});

test("a held handle is answered before the file's, not kept in it, and gone once let go", async () => {
  const CITY = "did:zu:cccccccccccccccccccccccc";
  handles.set("polis.test", ALICE);
  const release = handles.hold("Polis.Test", CITY);
  expect(() => handles.hold("polis.test", ALICE)).toThrow(/already held/);
  expect(() => handles.hold("not a handle", CITY)).toThrow(/not a handle/);
  const handler = createHandler({ storage, keys: staticKeys({}), handles });
  expect(await (await handler(new Request("http://polis.test/.well-known/zu-did"))).text()).toBe(CITY);
  release();
  expect(await (await handler(new Request("http://polis.test/.well-known/zu-did"))).text()).toBe(ALICE);
  handles.remove("polis.test");
  expect((await handler(new Request("http://polis.test/.well-known/zu-did"))).status).toBe(404);
});

test("a request with a valid statement is made for its DID; without one, for nobody; a bad one is refused", async () => {
  const opts = { isCurrentKey: staticKeys({ [ALICE]: [alice.pub] }).isCurrentKey, nonces: new NonceStore() };
  const url = "https://pol.4seas.example/.well-known/zu-svc";
  const signed = new Request(url, { headers: { authorization: await authorize(ALICE, url, alice) } });
  expect(await askingDid(signed, opts)).toBe(ALICE);
  expect(await askingDid(new Request(url), opts)).toBeUndefined();
  await expect(requireDid(new Request(url), opts)).rejects.toBeInstanceOf(Unauthorized);
  const elsewhere = new Request("https://other.example/x", { headers: { authorization: await authorize(ALICE, url, alice) } });
  await expect(askingDid(elsewhere, opts)).rejects.toThrow(/for https:\/\/pol/);
  await expect(askingDid(new Request(url, { headers: { authorization: "Zu !!" } }), opts)).rejects.toBeInstanceOf(Unauthorized);
});
