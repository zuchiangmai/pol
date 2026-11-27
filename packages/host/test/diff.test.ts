import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bodyCid,
  DiffRequestError,
  decode,
  diffWithHost,
  encode,
  fromHex,
  type Header,
  NEGENTROPY_V1,
  Negentropy,
  NegentropyStorage,
  type RecordInput,
  recordCid,
  recordCidOfId,
  recordItem,
  type Signer,
  secretKeySigner,
  signRecord,
  toHex,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createHandler, DiffSets, deliver, type HandlerOptions, listen, Storage, staticKeys } from "../src/index.ts";

// RFC 8032 test keys: public, never for real data.
const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const bob = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const T = 1794528000000;

let root: string;
let storage: Storage;
let opts: HandlerOptions;
let server: Server | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pol-diff-"));
  storage = new Storage(root);
  opts = { storage, keys: staticKeys({ [ALICE]: [alice.pub], [BOB]: [bob.pub] }) };
});

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
  server = undefined;
  storage.close();
  rmSync(root, { recursive: true, force: true });
});

/** Whether the host keeps the sets it compares between requests (sets.ts), as host-sync does, or reads each for each request. */
let keepSets = false;

/** Serves the host and returns its zu-diff URL. */
async function serve(extra: Partial<HandlerOptions> = {}): Promise<string> {
  const sets = keepSets ? { diffSets: new DiffSets(storage, 1_000_000) } : {};
  server = await listen(createHandler({ ...opts, ...sets, ...extra }), 0);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/.well-known/zu-diff`;
}

async function make(signer: Signer, input: Omit<RecordInput, "body">, body: ValueMap | null): Promise<Header> {
  return signRecord({ ...input, body: body ? bodyCid(body) : null }, signer);
}

async function send(headers: Header[]): Promise<void> {
  const stat = await deliver(opts, decode(encode({ recs: headers })));
  for (const s of Object.values(stat)) expect(["ok", "want"]).toContain(s);
}

const id = (h: Header) => toHex(recordCid(h).digest);
const hex = (ids: Uint8Array[]) => new Set(ids.map(toHex));

/** Events of a city: some on both sides, some only on the host, some only on the client. */
async function city() {
  const v1 = await make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "k1", at: T }, { n: 1 });
  const v2 = await make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "k1", at: T + 1, prev: [recordCid(v1)] }, { n: 2 });
  const removal = await make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "k1", at: T + 2, prev: [recordCid(v2)] }, null);
  // more than 5 minutes ahead of the host's clock: held back, but held
  const ahead = await make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "k2", at: Date.now() + 86_400_000 }, { n: 3 });
  const note = await make(bob, { by: BOB, to: CITY, type: "ev/note", key: "n1", at: T + 5 }, { n: 4 });
  const shared: Header[] = [];
  for (let i = 0; i < 70; i++) {
    const signer = i % 2 ? alice : bob;
    shared.push(await make(signer, { by: i % 2 ? ALICE : BOB, to: CITY, type: "ev/event", key: `s${i}`, at: T + 100 + i }, { i }));
  }
  const clientOnly = [
    await make(bob, { by: BOB, to: CITY, type: "ev/event", key: "c1", at: T + 50 }, { c: 1 }),
    await make(alice, { by: ALICE, to: CITY, type: "ev/note", key: "c2", at: T + 500 }, { c: 2 }),
  ];
  // outside the set ev/* in CITY
  const elsewhere = await make(bob, { by: BOB, type: "ev/event", key: "e1", at: T + 7 }, { e: 1 });
  const page = await make(alice, { by: ALICE, to: CITY, type: "doc/page", key: "p1", at: T + 8 }, { p: 1 });

  await send([v1, v2, removal, ahead, note, ...shared, elsewhere, page]);
  return { v1, v2, removal, ahead, note, shared, clientOnly, elsewhere, page };
}

describe.each([
  ["each set read for each request", false],
  ["the sets kept between requests", true],
])("zu-diff, %s", (_name, keep) => {
  beforeEach(() => {
    keepSets = keep;
  });

  test("a record that reaches the host after a comparison is in the next one", async () => {
    const c = await city();
    const url = await serve();
    const all = [c.v1, c.v2, c.removal, c.ahead, c.note, ...c.shared];
    expect((await diffWithHost(url, { to: CITY, type: "ev/*" }, all.map(recordItem))).need).toEqual([]);
    const late = await make(bob, { by: BOB, to: CITY, type: "ev/note", key: "late", at: T + 3 }, { late: 1 });
    await send([late]);
    const diff = await diffWithHost(url, { to: CITY, type: "ev/*" }, all.map(recordItem));
    expect(hex(diff.need)).toEqual(new Set([id(late)]));
    // The least `at` it can have is at or before its own.
    expect(diff.needSince[0] as bigint).toBeLessThanOrEqual(BigInt(T + 3));
    expect(hex((await diffWithHost(url, { by: BOB }, [])).need).has(id(late))).toBe(true);
  });

  test("finds what each side lacks, including replaced, removed and held-back records", async () => {
    const c = await city();
    const url = await serve();
    const client = [...c.shared, ...c.clientOnly].map(recordItem);
    const diff = await diffWithHost(url, { to: CITY, type: "ev/*" }, client);
    expect(hex(diff.have)).toEqual(new Set(c.clientOnly.map(id)));
    expect(hex(diff.need)).toEqual(new Set([c.v1, c.v2, c.removal, c.ahead, c.note].map(id)));
    // what the client lacks is fetched by CID
    expect(diff.need.map((i) => recordCidOfId(i).toString()).sort()).toEqual(
      [c.v1, c.v2, c.removal, c.ahead, c.note].map((h) => recordCid(h).toString()).sort(),
    );
  });

  test("the set is named by by, to and type", async () => {
    const c = await city();
    const url = await serve();
    const aliceAll = [c.v1, c.v2, c.removal, c.ahead, c.page, ...c.shared.filter((h) => h.by === ALICE)];
    const byAlice = await diffWithHost(url, { by: ALICE }, []);
    expect(hex(byAlice.need)).toEqual(new Set(aliceAll.map(id)));

    const events = await diffWithHost(url, { type: "ev/event" }, c.shared.map(recordItem));
    expect(hex(events.need)).toEqual(new Set([c.v1, c.v2, c.removal, c.ahead, c.elsewhere].map(id)));
    expect(events.have).toEqual([]);

    const nobody = await diffWithHost(url, { by: "did:zu:nobodynobodynobodynobody", type: "ev/*" }, [recordItem(c.note)]);
    expect(hex(nobody.have)).toEqual(new Set([id(c.note)]));
    expect(nobody.need).toEqual([]);
  });

  test("identical sets end after one request", async () => {
    const c = await city();
    const url = await serve();
    const all = [c.v1, c.v2, c.removal, c.ahead, c.note, ...c.shared].map(recordItem);
    expect(await diffWithHost(url, { to: CITY, type: "ev/*" }, all)).toEqual({ have: [], need: [], needSince: [], rounds: 1 });
  });

  test("an answer cut short by the host's frame size limit is finished in later rounds", async () => {
    const c = await city();
    const more: Header[] = [];
    for (let i = 0; i < 60; i++) more.push(await make(bob, { by: BOB, to: CITY, type: "ev/note", key: `m${i}`, at: T + 1000 + i }, { i }));
    await send(more);
    const url = await serve({ diffFrameSizeLimit: 4096 });
    // An empty client asks for everything; 135 IDs do not fit in one answer of 4096 bytes.
    const diff = await diffWithHost(url, { to: CITY, type: "ev/*" }, []);
    expect(hex(diff.need)).toEqual(new Set([c.v1, c.v2, c.removal, c.ahead, c.note, ...c.shared, ...more].map(id)));
    expect(diff.rounds).toBeGreaterThanOrEqual(2);
  });

  test("the host keeps nothing between requests: another host process answers the next message the same", async () => {
    const c = await city();
    const url = await serve();
    // The client's last range runs to infinity and holds 40 of the host's records, so the host answers it with fingerprints.
    const client = new Negentropy(NegentropyStorage.of(c.shared.slice(0, 32).map(recordItem)));
    const post = async (to: string, body: Uint8Array<ArrayBuffer>) =>
      new Uint8Array(await (await fetch(`${to}?to=${CITY}&type=ev/*`, { method: "POST", body })).arrayBuffer());
    const first = await post(url, client.initiate());
    const second = client.reconcile(first).output;
    expect(second).not.toBeNull();

    const other = new Storage(root);
    const otherServer = await listen(createHandler({ ...opts, storage: other }), 0);
    try {
      const otherUrl = `http://127.0.0.1:${(otherServer.address() as AddressInfo).port}/.well-known/zu-diff`;
      expect(toHex(await post(otherUrl, second as Uint8Array<ArrayBuffer>))).toBe(
        toHex(await post(url, second as Uint8Array<ArrayBuffer>)),
      );
    } finally {
      await new Promise<void>((resolve) => otherServer.close(() => resolve()));
      other.close();
    }
  });

  test("answers in octet-stream with CORS open; 400 for a set it declines or a message it cannot parse", async () => {
    await city();
    const url = await serve({ maxRequestBytes: 64 * 1024 });
    const first = new Negentropy(NegentropyStorage.of([])).initiate();
    const post = (query: string, body: Uint8Array<ArrayBuffer> = first) => fetch(`${url}${query}`, { method: "POST", body });

    const ok = await post(`?to=${CITY}&type=ev/*`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/octet-stream");
    expect(ok.headers.get("access-control-allow-origin")).toBe("*");

    // a set the host declines, as it declines the query: neither by nor type
    expect((await post(`?to=${CITY}`)).status).toBe(400);
    // parameters that narrow or paginate a query rather than naming a set, or invalid time windows
    expect((await post(`?type=ev/event&key=k1`)).status).toBe(400);
    expect((await post(`?type=ev/event&n=10`)).status).toBe(400);
    expect((await post(`?type=ev/event&since=-1`)).status).toBe(400);
    expect((await post(`?type=ev/event&since=${T}&until=${T}`)).status).toBe(400);
    expect((await post(`?type=ev/event&since=${T + 10}&until=${T}`)).status).toBe(400);
    // a filter written wrongly
    expect((await post("?type=Ev/event")).status).toBe(400);
    expect((await post("?by=alice")).status).toBe(400);
    expect((await post(`?type=ev/event&type=ev/note`)).status).toBe(400);
    // messages that cannot be parsed
    const bad = await post("?type=ev/event", new Uint8Array(0));
    expect(bad.status).toBe(400);
    expect(bad.headers.get("access-control-allow-origin")).toBe("*");
    expect((await post("?type=ev/event", new Uint8Array([0x00]))).status).toBe(400);
    expect((await post("?type=ev/event", new Uint8Array([NEGENTROPY_V1, 0x00, 0x00, 0x01, 0xaa]))).status).toBe(400);
    expect((await post("?type=ev/event", new Uint8Array(70 * 1024).fill(NEGENTROPY_V1))).status).toBe(413);

    // a version the host does not know: one byte, the version it supports
    const v2 = await post("?type=ev/event", new Uint8Array([0x62, 0x00, 0x00, 0x00]));
    expect(v2.status).toBe(200);
    expect([...new Uint8Array(await v2.arrayBuffer())]).toEqual([NEGENTROPY_V1]);

    expect((await fetch(`${url}?type=ev/event`)).status).toBe(405);
    const pre = await fetch(url, { method: "OPTIONS" });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-methods")).toBe("POST");
  });

  test("diffWithHost reports a refusal with its status", async () => {
    const url = await serve();
    const err = await diffWithHost(url, { to: CITY }, []).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DiffRequestError);
    expect((err as DiffRequestError).status).toBe(400);
  });

  test("timestamps beyond 2^53 are read from storage exactly", async () => {
    // A signer may state any `at` up to signed 64 bits. These headers are not signed again after `at`
    // is changed: the store does not check, and only `at` and the CID are read for a comparison.
    const signed = await make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "far", at: T }, { n: 1 });
    const store = storage.person(ALICE);
    const far = Array.from({ length: 40 }, (_, i) => ({ ...signed, at: 2n ** 53n + 1n + 2n * BigInt(i) }) as Header);
    for (const h of far) store.put(recordCid(h), encode(h), h);
    const items = store.items({ type: "ev/event" });
    expect(items.map((i) => i.timestamp).sort((a, b) => (a < b ? -1 : 1))).toEqual(far.map((h) => h.at));
    const url = await serve();
    // 2^53 + 1 and the other odd values cannot be JavaScript numbers; read as numbers, the ranges would not match.
    expect(await diffWithHost(url, { by: ALICE }, far.map(recordItem))).toEqual({ have: [], need: [], needSince: [], rounds: 1 });
    const fewer = await diffWithHost(url, { by: ALICE }, far.slice(1).map(recordItem));
    expect(hex(fewer.need)).toEqual(new Set([id(far[0] as Header)]));
  });

  test("windowed [since, until) sets reconcile only records inside the interval", async () => {
    const c = await city();
    const url = await serve();
    // Window [T + 110, T + 130): holds shared[10..29] (20 records) in catalog and Alice's subset in person store.
    const inWindow = c.shared.filter((h) => Number(h.at) >= T + 110 && Number(h.at) < T + 130);
    expect(inWindow).toHaveLength(20);

    // Client holds the first 15 of the window; host holds all 20 plus 50+ records outside [T + 110, T + 130).
    const catDiff = await diffWithHost(
      url,
      { to: CITY, type: "ev/*", since: T + 110, until: T + 130 },
      inWindow.slice(0, 15).map(recordItem),
    );
    expect(catDiff.have).toEqual([]);
    expect(hex(catDiff.need)).toEqual(new Set(inWindow.slice(15).map(id)));

    // Per-person store (`by: ALICE`) applies the exact same [since, until) bounds.
    const aliceWindow = inWindow.filter((h) => h.by === ALICE);
    const personDiff = await diffWithHost(url, { by: ALICE, type: "ev/*", since: T + 110, until: T + 130 }, []);
    expect(hex(personDiff.need)).toEqual(new Set(aliceWindow.map(id)));
  });
});
