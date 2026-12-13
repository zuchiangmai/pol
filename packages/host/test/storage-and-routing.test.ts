import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bodyCid, decode, encode, fromHex, type Header, recordCid, secretKeySigner, service, signRecord, type ValueMap } from "@pol/zu";
import { afterEach, describe, expect, it } from "vitest";
import { createHandler, DiffSets, deliver, diffSet, type HostOptions, provider, Services, Storage, staticKeys } from "../src/index.ts";

const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const bob = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const T = 1_794_528_000_000;
const HOST = "http://pol.test";
const KEYS = staticKeys({ [ALICE]: [alice.pub], [BOB]: [bob.pub] });

const dirs: string[] = [];
const opened: Storage[] = [];

afterEach(() => {
  for (const storage of opened.splice(0)) storage.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function openStorage(): Storage {
  const dir = mkdtempSync(join(tmpdir(), "pol-host-open-"));
  dirs.push(dir);
  const storage = new Storage(dir, { now: () => T + 1_000_000 });
  opened.push(storage);
  return storage;
}

function send(opts: HostOptions, header: Header, body: ValueMap | null): Promise<Record<string, string>> {
  const request: ValueMap = { recs: [header] };
  if (body) request.blocks = { [bodyCid(body).toString()]: body };
  return deliver(opts, decode(encode(request)));
}

describe("record storage, comparison and service routing", () => {
  it("a removal discards the body of every version it follows also when the version between them arrives after the removal", async () => {
    const first = { n: 1 };
    const second = { n: 2 };
    const v1 = await signRecord({ by: ALICE, to: CITY, type: "ev/event", key: "k", at: T, body: bodyCid(first) }, alice);
    const v2 = await signRecord(
      { by: ALICE, to: CITY, type: "ev/event", key: "k", at: T + 1, prev: [recordCid(v1)], body: bodyCid(second) },
      alice,
    );
    const rm = await signRecord({ by: ALICE, to: CITY, type: "ev/event", key: "k", at: T + 2, prev: [recordCid(v2)], body: null }, alice);
    const storage = openStorage();
    const opts = { storage, keys: KEYS };
    await send(opts, v1, first);
    await send(opts, rm, null);
    await send(opts, v2, second);
    const store = storage.person(ALICE);
    expect(store.isGone(recordCid(v2))).toBe(true);
    expect(store.isGone(recordCid(v1))).toBe(true);
    expect(store.hasBody(bodyCid(first))).toBe(false);
  });

  it("GET zu-recs refuses a cursor whose time lies outside signed 64 bits with 400, as it refuses since and until", async () => {
    const storage = openStorage();
    const v1 = await signRecord({ by: ALICE, to: CITY, type: "ev/event", key: "k", at: T, body: null }, alice);
    await send({ storage, keys: KEYS }, v1, null);
    const handler = createHandler({ storage, keys: KEYS });
    const limit = 2n ** 63n;
    for (const at of [limit, -limit - 1n, limit - 1n, -limit]) {
      const from = `${at}.${recordCid(v1)}`;
      const res = await handler(new Request(`${HOST}/.well-known/zu-recs?by=${ALICE}&from=${from}`));
      expect(res.status).toBe(at >= limit || at < -limit ? 400 : 200);
    }
  });

  it("POST zu-svc answers 404 for a call named constructor on a service with call wards", async () => {
    const d = service({ $type: "svc", v: 1, name: "echo", calls: { say: { args: { type: "map" }, ret: { type: "map" } } } });
    const services = new Services();
    services.load(CITY, provider(d, { say: async () => ({}) }, undefined, { say: { allows: () => true } }));
    const handler = createHandler({ storage: openStorage(), keys: KEYS, services });
    const res = await handler(new Request(`${HOST}/.well-known/zu-svc/echo/constructor`, { method: "POST", body: encode({}).slice() }));
    expect(res.status).toBe(404);
  });

  it.each([ALICE, BOB])("a kept set matches a fresh comparison when the host forgets %s", async (forgotten) => {
    const storage = openStorage();
    const sets = new DiffSets(storage, 1_000_000);
    const a = await signRecord({ by: ALICE, to: CITY, type: "ev/event", key: "a", at: T, body: null }, alice);
    const b = await signRecord({ by: BOB, to: CITY, type: "ev/event", key: "b", at: T, body: null }, bob);
    await send({ storage, keys: KEYS }, a, null);
    await send({ storage, keys: KEYS }, b, null);
    const filter = { to: CITY, type: "ev/event" };
    expect(sets.view(filter).size).toBe(2);
    const frontier = { ...filter, frontier: true };
    expect(sets.view(frontier).size).toBe(2);
    expect(() =>
      storage.write(() => {
        storage.forget(forgotten);
        throw new Error("cancel");
      }),
    ).toThrow("cancel");
    expect(sets.view(filter).size).toBe(2);
    storage.forget(forgotten);
    expect(sets.view(filter).size).toBe(diffSet(storage, filter).size);
    expect(sets.view(frontier).size).toBe(diffSet(storage, frontier).size);
    await send({ storage, keys: KEYS }, forgotten === ALICE ? a : b, null);
    expect(sets.view(filter).size).toBe(2);
    expect(sets.view(frontier).size).toBe(2);
  });
});
