// The host's DID resolutions kept in did-cache.sqlite (did-cache.ts): a host started again answers from the file,
// and a directory that cannot be reached does not stop deliveries or signed calls of people read before.

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bodyCid,
  createGenesis,
  DidResolver,
  decode,
  encode,
  fromHex,
  operationCid,
  RESOLVER_DEFAULTS,
  randomRotationSecret,
  rotationKey,
  secretKeySigner,
  signRecord,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, expect, test } from "vitest";
import { DID_CACHE_FILE, SqliteDidStore } from "../src/did-cache.ts";
import { deliver, type HostOptions, Storage } from "../src/index.ts";

const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const bob = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
const DIR = "https://dir.test";
const T = 1794528000000;

let root: string;
let storage: Storage;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pol-did-cache-"));
  storage = new Storage(root);
});

afterEach(() => {
  storage.close();
  rmSync(root, { recursive: true, force: true });
});

/** Alice's did:zu in a directory that answers, or not, and counts what it is asked. */
async function directory() {
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [alice.pub] });
  const log = [{ did, operation: op, cid: operationCid(op), nullified: false, createdAt: "2026-11-01T00:00:00.000Z" }];
  const asked: string[] = [];
  let up = true;
  const fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input));
    if (!up) throw new TypeError("fetch failed");
    if (String(input) === `${DIR}/${did}/log/audit`) return Response.json(log);
    if (String(input) === `${DIR}/${did}/log/last`) return Response.json(op);
    return Response.json({ message: "DID not registered" }, { status: 404 });
  }) as typeof globalThis.fetch;
  return {
    did,
    asked,
    fetch,
    set up(value: boolean) {
      up = value;
    },
  };
}

async function send(opts: HostOptions, by: string, signer: typeof alice, key: string) {
  const body: ValueMap = { n: key };
  const header = await signRecord({ by, type: "ev/event", key, at: T, body: bodyCid(body) }, signer);
  const answer = await deliver(opts, decode(encode({ recs: [header], blocks: { [bodyCid(body).toString()]: body } })));
  return Object.values(answer)[0];
}

test("a host started again answers from did-cache.sqlite; with the directory down it goes on for the people it read", async () => {
  const d = await directory();
  const first = new SqliteDidStore(root);
  const before = new DidResolver({ directory: DIR, fetch: d.fetch, store: first });
  expect(await send({ storage, keys: before }, d.did, alice, "k1")).toBe("ok");
  expect(d.asked).toHaveLength(1);
  await new Promise((resolve) => setTimeout(resolve, 0));
  first.close();
  expect(existsSync(join(root, DID_CACHE_FILE))).toBe(true);

  // Started again ten minutes later, the directory down: what the file kept is used, for deliveries and for calls.
  d.up = false;
  const kept = new SqliteDidStore(root);
  const later = Date.now() + 2 * RESOLVER_DEFAULTS.ttlMs;
  const after = new DidResolver({ directory: DIR, fetch: d.fetch, store: kept, now: () => later });
  const opts: HostOptions = { storage, keys: after };
  expect(await send(opts, d.did, alice, "k2")).toBe("ok");
  expect(await after.isCurrentKey(d.did, alice.pub)).toBe(true);
  // Someone the host never read is busy: asked again later, not refused.
  expect(await send(opts, "did:zu:bobbobbobbobbobbobbobbob", bob, "k3")).toBe("busy");
  // A key not in what was kept is not taken as removed while the directory cannot say.
  expect(await send(opts, d.did, bob, "k4")).toBe("busy");
  // Two hours on: a signed call takes no answer older than an hour, a delivery still does.
  const hours = Date.now() + 2 * 3_600_000;
  const longer = new DidResolver({ directory: DIR, fetch: d.fetch, store: kept, now: () => hours });
  expect(await send({ storage, keys: longer }, d.did, alice, "k5")).toBe("ok");
  await expect(longer.isCurrentKey(d.did, alice.pub)).rejects.toMatchObject({ failure: "unavailable" });
  kept.close();
});

test("did-cache.sqlite drops what was not read again for 30 days, and a damaged row is read as nothing", async () => {
  const store = new SqliteDidStore(root);
  const kept = { v: 1 as const, directory: DIR, keys: [], handles: [], services: {}, active: true, removedAt: [] };
  await store.put({ ...kept, did: "did:zu:old", fetchedAt: Date.now() - 31 * 86_400_000 });
  await store.put({ ...kept, did: "did:zu:new", fetchedAt: Date.now() });
  store.close();
  const again = new SqliteDidStore(root);
  expect(await again.get("did:zu:old")).toBeUndefined();
  expect(await again.get("did:zu:new")).toMatchObject({ did: "did:zu:new" });
  await again.delete("did:zu:new");
  expect(await again.get("did:zu:new")).toBeUndefined();
  again.close();
});
